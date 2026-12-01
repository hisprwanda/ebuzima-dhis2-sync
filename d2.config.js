/** @type {import('@dhis2/cli-app-scripts').D2Config} */
const config = {
    type: 'app',
    name: 'ebuzima-dhis2-sync',
    title: 'eBuzima DHIS2 Sync',
    author: 'HISP Rwanda',
    description: 'Send aggregate data from ERPNext Healthcare to DHIS2 data sets',
    entryPoints: {
        app: './src/App.jsx',
    },
}

module.exports = config
